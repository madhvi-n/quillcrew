import os
import sys

# Make linkedin_generator importable without installing the CLI as a package.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
